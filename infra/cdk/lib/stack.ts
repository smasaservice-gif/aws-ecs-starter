import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecs_patterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as iam from 'aws-cdk-lib/aws-iam';

export class EcsFargateStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Parameters for optional GitHub OIDC role
    const githubOwner = new cdk.CfnParameter(this, 'GitHubOwner', {
      type: 'String',
      default: '',
      description: 'GitHub org/user (optional, to create an OIDC deploy role)',
    });
    const githubRepo = new cdk.CfnParameter(this, 'GitHubRepo', {
      type: 'String',
      default: '',
      description: 'GitHub repository name (optional)',
    });
    const githubBranch = new cdk.CfnParameter(this, 'GitHubBranch', {
      type: 'String',
      default: 'main',
      description: 'Branch permitted to assume the deploy role',
    });
    const createOidcRole = new cdk.CfnParameter(this, 'CreateOidcRole', {
      type: 'String',
      allowedValues: ['true','false'],
      default: 'true',
      description: 'Whether to create GitHub OIDC provider + deploy role',
    });

    // VPC with 2 AZs, 1 NAT for cost
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 1,
    });

    // ECR repository
    const repo = new ecr.Repository(this, 'EcrRepo', {
      repositoryName: 'myapp',
      imageScanOnPush: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteImages: true,
    });

    // ECS cluster
    const cluster = new ecs.Cluster(this, 'Cluster', {
      vpc,
      containerInsights: true,
      clusterName: 'myapp-dev-cluster',
    });

    // Log group
    const logGroup = new logs.LogGroup(this, 'LogGroup', {
      logGroupName: '/ecs/myapp',
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Task roles
    const taskRole = new iam.Role(this, 'TaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      description: 'App task role for myapp (read secrets/params etc.)',
    });

    const execRole = new iam.Role(this, 'ExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy')
      ],
      description: 'Execution role for pulling images and writing logs',
    });

    // Fargate task definition
    const taskDef = new ecs.FargateTaskDefinition(this, 'TaskDef', {
      family: 'myapp-taskdef',
      cpu: 512,
      memoryLimitMiB: 1024,
      taskRole,
      executionRole: execRole,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64 }
    });

    const container = taskDef.addContainer('myapp', {
      image: ecs.ContainerImage.fromEcrRepository(repo, 'latest'),
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: 'ecs' }),
      environment: {
        NODE_ENV: 'production',
      }
    });

    container.addPortMappings({ containerPort: 3000 });

    // ALB Fargate service (public)
    const svc = new ecs_patterns.ApplicationLoadBalancedFargateService(this, 'Service', {
      cluster,
      taskDefinition: taskDef,
      publicLoadBalancer: true,
      desiredCount: 1,
      listenerPort: 80,
      serviceName: 'myapp-service',
      assignPublicIp: false,
    });

    // Auto scale based on CPU
    const scaling = svc.service.autoScaleTaskCount({ minCapacity: 1, maxCapacity: 4 });
    scaling.scaleOnCpuUtilization('CpuScaling', { targetUtilizationPercent: 60 });

    // Optional: GitHub OIDC provider + role for deploys
    let roleArnOutputValue = 'NOT_CREATED';
    if (createOidcRole.valueAsString === 'true' && githubOwner.valueAsString !== '' && githubRepo.valueAsString !== '') {
      const provider = new iam.OpenIdConnectProvider(this, 'GitHubOIDC', {
        url: 'https://token.actions.githubusercontent.com',
        clientIds: ['sts.amazonaws.com']
      });

      const deployRole = new iam.Role(this, 'GitHubActionsDeployRole', {
        roleName: 'github-actions-deploy',
        description: 'Role assumed by GitHub Actions via OIDC to deploy to ECS/ECR',
        assumedBy: new iam.FederatedPrincipal(
          provider.openIdConnectProviderArn,
          {
            "StringEquals": { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
            "StringLike": {
              "token.actions.githubusercontent.com:sub": `repo:${githubOwner.valueAsString}/${githubRepo.valueAsString}:ref:refs/heads/${githubBranch.valueAsString}`
            }
          },
          "sts:AssumeRoleWithWebIdentity"
        )
      });

      // Minimal permissions for ECR push, ECS deploy, logs describe, and pass roles
      deployRole.addManagedPolicy(iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonEC2ContainerRegistryPowerUser'));
      deployRole.addToPolicy(new iam.PolicyStatement({
        actions: [
          "ecs:Describe*",
          "ecs:UpdateService",
          "ecs:RegisterTaskDefinition",
          "ecs:List*"
        ],
        resources: ["*"]
      }));
      deployRole.addToPolicy(new iam.PolicyStatement({
        actions: ["iam:PassRole"],
        resources: [execRole.roleArn, taskRole.roleArn]
      }));
      deployRole.addToPolicy(new iam.PolicyStatement({
        actions: ["logs:DescribeLogGroups","logs:DescribeLogStreams"],
        resources: ["*"]
      }));

      roleArnOutputValue = deployRole.roleArn;
    }

    // Useful outputs
    new cdk.CfnOutput(this, 'LoadBalancerDNS', { value: svc.loadBalancer.loadBalancerDnsName });
    new cdk.CfnOutput(this, 'ClusterName', { value: cluster.clusterName });
    new cdk.CfnOutput(this, 'ServiceName', { value: svc.service.serviceName });
    new cdk.CfnOutput(this, 'ContainerName', { value: container.containerName });
    new cdk.CfnOutput(this, 'EcrRepositoryUri', { value: repo.repositoryUri });
    new cdk.CfnOutput(this, 'TaskDefinitionFamily', { value: taskDef.family });
    new cdk.CfnOutput(this, 'GitHubDeployRoleArn', { value: roleArnOutputValue });
  }
}
